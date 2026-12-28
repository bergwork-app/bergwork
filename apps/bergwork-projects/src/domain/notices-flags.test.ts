// #262 (Rückmeldung 27.11.2026: die Ausrufezeichen auch an Reitern und Tabs zeigen, damit sie bis zum Eintrag führen): Ableitung der ! für Reiter, Fenster-Tabs und Zeilen aus derselben Liste wie Glocke und Projektleiste.
import { describe, expect, it } from "vitest";
import { flaggedAt, flaggedIds, flaggedProjects, openRefs, type FeedEntry } from "./notices";

const entry = (key: string, target: FeedEntry["target"], state: FeedEntry["state"] = "open"): FeedEntry => ({ key, kind: "ping", what: target?.kind ?? "task", at: "2026-11-27T10:00:00.000Z", projectId: target?.projectId ?? null, title: key, ackValue: "", target, state });

const feed: FeedEntry[] = [
  entry("t1", { kind: "task", id: "task-1", projectId: "p-a", scope: "personal" }),
  entry("m1", { kind: "mail", id: "conv-1", projectId: "p-a", scope: "personal" }),
  entry("e1", { kind: "event", id: "ev-1@2026-11-30", projectId: "p-b", scope: "personal" }),
  entry("c1", { kind: "chat", id: "msg-1", channelId: "ch-1", projectId: "p-b", scope: "company" }),
  entry("m2", { kind: "mail", id: "conv-2", projectId: null, scope: "personal" }),
  // erledigt bzw. gesehen: nicht offen → nirgends
  entry("t2", { kind: "task", id: "task-2", projectId: "p-a", scope: "personal" }, "gone"),
  // hier nicht gefunden (kein Ziel): zählt an der Glocke, führt aber nirgends hin
  entry("x", null),
];

describe("! bis zum Eintrag (#262)", () => {
  const refs = openRefs(feed);

  it("nur offene Einträge mit Ziel, dieselben Projekte wie die Projektleiste", () => {
    expect(refs.map((r) => r.key)).toEqual(["t1", "m1", "e1", "c1", "m2"]);
    expect(new Set(refs.flatMap((r) => (r.projectId ? [r.projectId] : [])))).toEqual(flaggedProjects(feed));
  });

  it("Reiter im Projekt: nur dort, wo ein offener Eintrag liegt", () => {
    expect(flaggedAt(refs, { projectId: "p-a", area: "tasks" }).map((r) => r.key)).toEqual(["t1"]);
    expect(flaggedAt(refs, { projectId: "p-a", area: "mail" }).map((r) => r.key)).toEqual(["m1"]);
    expect(flaggedAt(refs, { projectId: "p-a", area: "calendar" })).toEqual([]);
    expect(flaggedAt(refs, { projectId: "p-b", area: "calendar" }).map((r) => r.key)).toEqual(["e1"]);
    expect(flaggedAt(refs, { projectId: "p-b", area: "chat" }).map((r) => r.key)).toEqual(["c1"]);
  });

  it("Fenster-Tab mit ganzem Projekt: alle offenen Einträge darunter (Haken nimmt alle)", () => {
    expect(flaggedAt(refs, { projectId: "p-a" }).map((r) => r.key)).toEqual(["t1", "m1"]);
    expect(flaggedAt(refs, { projectId: "p-c" })).toEqual([]);
  });

  it("Bereich ohne Projekt (persönliche Mail): nur Einträge ohne Projekt in diesem Bereich", () => {
    expect(flaggedAt(refs, { projectId: null, scope: "personal", area: "mail" }).map((r) => r.key)).toEqual(["m2"]);
    expect(flaggedAt(refs, { projectId: null, scope: "company", area: "mail" })).toEqual([]);
  });

  it("Zeilen: Mail je Gespräch, Termin ohne Vorkommen, Chat je Kanal", () => {
    expect(flaggedIds(refs, "mail")).toEqual(new Set(["conv-1", "conv-2"]));
    expect(flaggedIds(refs, "task")).toEqual(new Set(["task-1"]));
    expect(flaggedIds(refs, "event")).toEqual(new Set(["ev-1"]));
    expect(flaggedIds(refs, "chat")).toEqual(new Set(["ch-1"]));
  });
});
