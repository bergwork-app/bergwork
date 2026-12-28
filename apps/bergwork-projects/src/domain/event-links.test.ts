// Regeln der Terminzuordnung fürs Team (domain/event-links.ts) ohne Microsoft 365.

import { describe, expect, it } from "vitest";
import type { CalendarEvent, EventLinkEntry, Project, State } from "./types";
import { compactLinks, mergeLinkDoc, planLinkRepairs, resolveEventLinks, snapshotOf, stubId, tombstoneSettled } from "./event-links";

const project = (id: string, extra: Partial<Project> = {}): Project =>
  ({ id, number: "", name: id, icon: "x", createdAt: "", ownerId: "me", memberIds: [], archived: false, variables: [], roles: [], outlookFolderIds: [], teamsChannelId: "", notebookId: "", lastActivity: "", graph: { id: `doc-${id}`, extra: { folderId: `f-${id}`, driveId: "d" } }, ...extra }) as Project;
const ev = (id: string, extra: Partial<CalendarEvent> = {}): CalendarEvent => ({ id, ownerId: "me", title: id, start: "2026-12-01T09:00:00.000Z", end: "2026-12-01T10:00:00.000Z", attendeeIds: [], graph: { id: `g-${id}` }, ...extra });
const entry = (at: string, extra: Partial<EventLinkEntry> = {}): EventLinkEntry => ({ by: "other", at, ...extra });

function state(events: CalendarEvent[], links: State["eventLinks"], projects = [project("A"), project("B")]): State {
  return { me: "me", projects, events, eventLinks: links } as unknown as State;
}

describe("Terminzuordnung: Entscheidung", () => {
  it("Projektdaten gelten für jede Kopie mit demselben Schlüssel", () => {
    const s = state([ev("x", { linkKey: "K", ownerId: "me", isOrganizer: false })], { A: { entries: { K: entry("2026-11-20") }, known: true } });
    resolveEventLinks(s);
    expect(s.events[0]!.projectId).toBe("A");
  });

  it("gelöst schlägt die alte Markierung der Kopie; ohne Eintrag gilt die Markierung (Altbestand)", () => {
    const s = state([ev("x", { linkKey: "K", ownProject: "A", projectId: "A" }), ev("y", { linkKey: "L", ownProject: "A" })], { A: { entries: { K: entry("2026-11-20", { removed: true }) }, known: true } });
    resolveEventLinks(s);
    expect(s.events[0]!.projectId).toBeUndefined();
    expect(s.events[1]!.projectId).toBe("A");
  });

  it("Widerspruch: früheste Zuordnung gilt, die andere steht dabei – unabhängig von der Reihenfolge der Dateien", () => {
    const links = { B: { entries: { K: entry("2026-11-21T10:00:00Z", { by: "jana" }) }, known: true }, A: { entries: { K: entry("2026-11-21T09:00:00Z", { by: "alex" }) }, known: true } };
    const s = state([ev("x", { linkKey: "K" })], links);
    resolveEventLinks(s);
    expect(s.events[0]!.projectId).toBe("A");
    expect(s.events[0]!.projectConflict).toEqual([{ projectId: "B", by: "jana", at: "2026-11-21T10:00:00Z" }]);
  });

  it("Vorkommen: eigener Eintrag vor dem der Serie; ohne eigenen gilt die Serie", () => {
    const master = ev("m", { linkKey: "S", recurrence: { freq: "weekly", interval: 1 } });
    const exc = ev("e", { linkKey: "S@2026-12-08", seriesId: "m" });
    const other = ev("o", { linkKey: "S@2026-12-15", seriesId: "m" });
    const s = state([master, exc, other], { A: { entries: { S: entry("1"), "S@2026-12-08": entry("2", { removed: true }) }, known: true }, B: { entries: { "S@2026-12-08": entry("2") }, known: true } });
    resolveEventLinks(s);
    expect(s.events.find((e) => e.id === "m")!.projectId).toBe("A");
    expect(s.events.find((e) => e.id === "e")!.projectId).toBe("B");
    expect(s.events.find((e) => e.id === "o")!.projectId).toBe("A");
  });

  it("Schreiben scheiterte (keine Rechte): eigene Zuordnung bleibt sichtbar", () => {
    const s = state([ev("x", { linkKey: "K", projectId: "A", linkError: { projectId: "A", text: "403", at: "2026-11-23" } })], { A: { entries: {}, known: true } });
    resolveEventLinks(s);
    expect(s.events[0]!.projectId).toBe("A");
  });

  it("eigene Änderung wartet noch: Projektdaten überschreiben sie nicht", () => {
    const s = state([ev("x", { linkKey: "K", projectId: "B" })], { A: { entries: { K: entry("1") }, known: true } });
    resolveEventLinks(s, (e) => e.id !== "x");
    expect(s.events[0]!.projectId).toBe("B");
  });

  it("Termine nur aus den Projektdaten: nur für Mitglieder, nie private, verschwinden mit dem Eintrag", () => {
    const links = { A: { entries: { K: entry("1", { owner: "alex", title: "Planung", start: "2026-12-01T09:00:00.000Z", end: "2026-12-01T10:00:00.000Z" }), P: entry("1", { owner: "alex" }) }, known: true } };
    const s = state([], links, [project("A", { ownerId: "alex", memberIds: ["me"] })]);
    resolveEventLinks(s);
    expect(s.events).toEqual([expect.objectContaining({ id: stubId("A", "K"), title: "Planung", projectId: "A", linked: true, readOnly: true, ownerId: "alex" })]);
    const outsider = state([], links, [project("A", { ownerId: "alex", memberIds: ["jana"] })]);
    resolveEventLinks(outsider);
    expect(outsider.events).toEqual([]);
    s.eventLinks = { A: { entries: { K: entry("2", { removed: true }) }, known: true } };
    resolveEventLinks(s);
    expect(s.events).toEqual([]);
  });

  it("privater Termin: nur der Schlüssel geht in die Projektdaten", () => {
    expect(snapshotOf(ev("x", { private: true, title: "Arzt" }))).toEqual({ owner: "me", organizer: true });
  });
});

describe("Terminzuordnung: Datei und Nachträge", () => {
  it("Zusammenführen: neuerer Eintrag gewinnt je Schlüssel; verschwundene Datei vergisst nichts", () => {
    const cache = { entries: { K: entry("2026-11-23T10:00:00Z", { by: "me" }), L: entry("2026-11-01") }, known: true };
    const merged = mergeLinkDoc(cache, { format: 1, events: { K: entry("2026-11-23T09:00:00Z"), L: entry("2026-11-02", { removed: true }) } }, { id: "i", eTag: "e2" });
    expect(merged.entries.K!.by).toBe("me");
    expect(merged.entries.L!.removed).toBe(true);
    const gone = mergeLinkDoc(cache, null, null);
    expect(gone).toMatchObject({ known: true, lost: true });
    expect(Object.keys(gone.entries)).toEqual(["K", "L"]);
  });

  it("Altbestand nachtragen nur bei gesichert gelesener Datei, nicht nach kürzlichem Fehlschlag, nicht bei Gelöstem", () => {
    const events = [ev("a", { linkKey: "A1", ownProject: "A" }), ev("b", { linkKey: "B1", ownProject: "A", linkError: { projectId: "A", text: "x", at: new Date().toISOString() } }), ev("c", { linkKey: "C1", ownProject: "A" })];
    const s = state(events, { A: { entries: { C1: entry("1", { removed: true }) }, known: true } });
    // c: vom Team gelöst, die Kopie trägt die Markierung noch → zurücknehmen (nicht nachtragen)
    expect(planLinkRepairs(s, { pending: new Set() }).map((r) => [r.ref, r.why])).toEqual([["a", "heal"], ["c", "clear"]]);
    s.eventLinks!.A!.known = false;
    expect(planLinkRepairs(s, { pending: new Set() })).toEqual([]);
  });

  it("Markierung zurücknehmen: nur eigene Kopien, nicht bei laufender Änderung, nicht wenn das Projekt sie wieder hat", () => {
    const d = ev("d", { linkKey: "D1", ownProject: "A", projectId: "A" });
    const events = [ev("c", { linkKey: "C1", ownProject: "A" }), d, ev("e", { linkKey: "E1", ownProject: "A", ownerId: "other" })];
    const s = state(events, { A: { entries: { C1: entry("1", { removed: true }), D1: entry("2", snapshotOf(d)), E1: entry("1", { removed: true }) }, known: true } });
    expect(planLinkRepairs(s, { pending: new Set() }).map((r) => [r.ref, r.why])).toEqual([["c", "clear"]]);
    expect(planLinkRepairs(s, { pending: new Set(["c"]) })).toEqual([]);
  });
});

describe("Aufräumen alter Grabsteine (termine.json, mails.json)", () => {
  const now = Date.parse("2026-11-24T12:00:00Z");
  const people = [
    { id: "me", email: "ich@example.org", graph: { id: "aad-me" } },
    { id: "mo", email: "Martin@example.org", graph: { id: "aad-mo" } },
  ] as unknown as State["people"];
  const device = (app: string, seen: string) => ({ devices: { g1: { app, seen } } });
  const team = project("A", { memberIds: ["me", "mo"] });
  const files = () => ({ alt: entry("2026-03-01T00:00:00Z", { removed: true }), neu: entry("2026-11-01T00:00:00Z", { removed: true }), zu: entry("2025-01-01T00:00:00Z") });

  it("fällt weg, wenn jeder im Projektteam nach dem Lösen mit einer Fassung abgeglichen hat, die Markierungen zurücknimmt", () => {
    const s = { people, graph: { personen: { at: "", people: { "aad-me": device("0.1.23", "2026-11-20T00:00:00Z"), "aad-x": { email: "martin@example.org", ...device("0.1.24", "2026-11-23T00:00:00Z") } } } } } as unknown as State;
    const entries = files();
    expect(compactLinks(entries, now, tombstoneSettled(s, team))).toBe(1);
    // Zuordnungen bleiben immer, jüngere Grabsteine auch
    expect(Object.keys(entries).sort()).toEqual(["neu", "zu"]);
  });

  it("bleibt, solange ein Kollege ihn noch braucht: ältere Fassung, nicht in personen.json, seit dem Lösen nicht gesehen", () => {
    const cases: Record<string, unknown>[] = [
      { "aad-me": device("0.1.23", "2026-11-20T00:00:00Z"), "aad-mo": device("0.1.22", "2026-11-23T00:00:00Z") },
      { "aad-me": device("0.1.23", "2026-11-20T00:00:00Z") },
      { "aad-me": device("0.1.23", "2026-11-20T00:00:00Z"), "aad-mo": device("0.1.23", "2026-03-03T00:00:00Z") },
    ];
    for (const known of cases) {
      const s = { people, graph: { personen: { at: "", people: known } } } as unknown as State;
      const entries = files();
      expect(compactLinks(entries, now, tombstoneSettled(s, team))).toBe(0);
    }
    // personen.json nicht gelesen bzw. ohne Prüfung: nichts
    expect(compactLinks(files(), now, tombstoneSettled({ people } as unknown as State, team))).toBe(0);
    expect(compactLinks(files(), now)).toBe(0);
  });

  it("Projekt ohne eigenes Team: das ganze Unternehmen zählt", () => {
    const s = { people, graph: { personen: { at: "", people: { "aad-me": device("0.1.23", "2026-11-20T00:00:00Z") } } } } as unknown as State;
    expect(compactLinks(files(), now, tombstoneSettled(s, project("A", { ownerId: "me" })))).toBe(0);
  });
});
